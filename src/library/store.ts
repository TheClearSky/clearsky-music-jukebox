import { useSyncExternalStore } from 'react';
import type MiniSearch from 'minisearch';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import { openLibraryDb, type LibraryDb, type StoredFolder } from './db';
import { isSessionCover, sessionCoverUrl } from './sessionCovers';
import { keepStorage } from '@/lib/keepStorage';
import { trackKeyOf } from './identity';
import { KEPT_ID, METADATA_VERSION, type Track } from './model';
import type { ScanProgress } from './scan';
import { startScan, type ScanHandle } from './scanClient';
import { buildIndex, loadIndex, patchIndex, serialiseIndex, trackId } from './search';
import { buildCopies, EMPTY_COPIES, type CopyIndex } from './copies';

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
  /** M11 WP5: every file of every shown song, by song (trackKey) and by linked folder (path order). `tracks` shows one
   * copy of each song; this keeps where all the copies are (the Folder filter, folder playlists). copies.ts. */
  copies: CopyIndex;
  index: MiniSearch | null;
  /** The folder being scanned. Its live progress (every ~200 ms) is in `scanProgressStore`, apart from this state, so a
   * progress tick re-renders only what shows it, not every screen that reads the library (M14 item 7). */
  scan: { folderId: string } | null;
  error: string | null;
};

let state: LibraryState = { ready: false, folders: [], tracks: [], copies: EMPTY_COPIES, index: null, scan: null, error: null };
/** Every stored file of a linked folder (all copies), by trackId: what `copies` is built from. */
let allRows = new Map<string, Track>();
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
/** True while a folder is being scanned; re-renders only when that flips (not on every progress tick). */
export function useScanning(): boolean {
  return useSyncExternalStore(libraryStore.subscribe, () => state.scan !== null);
}

export type ScanState = { folderId: string; progress: ScanProgress };
let progress: ScanState | null = null;
const progressListeners = new Set<() => void>();
const setProgress = (p: ScanState | null) => {
  progress = p;
  for (const l of progressListeners) l();
};
/** The running scan's live progress (null when none runs). */
export const scanProgressStore = {
  get: () => progress,
  subscribe(l: () => void) {
    progressListeners.add(l);
    return () => progressListeners.delete(l);
  },
};
export function useScanProgress(): ScanState | null {
  return useSyncExternalStore(scanProgressStore.subscribe, scanProgressStore.get);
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

/**
 * How folder `b` relates to folder `a` on disk. 2026-12-12: "if i add a folder twice, now every song is
 * duplicated, also it cant even detect its the same folder". isSameEntry/resolve need no permission.
 */
export type FolderRelation = 'same' | 'inside' | 'contains' | null;
export async function folderRelation(a: FileSystemDirectoryHandle, b: FileSystemDirectoryHandle): Promise<FolderRelation> {
  try {
    if (await a.isSameEntry(b)) return 'same';
  } catch {
    return null;
  }
  try {
    if (await a.resolve(b)) return 'inside'; // b is somewhere under a
  } catch {
    /* not supported or not related */
  }
  try {
    if (await b.resolve(a)) return 'contains'; // a is somewhere under b
  } catch {
    /* not supported or not related */
  }
  return null;
}

/**
 * One copy of each song in the library view: the same song (trackKey) found in two folders, or twice in one, shows
 * once. Prefers a copy whose folder can play right now. Pure, unit-tested.
 */
export function uniqueTracks(tracks: readonly Track[], playable: (folderId: string) => boolean = () => true): Track[] {
  const best = new Map<string, Track>();
  for (const t of tracks) {
    const had = best.get(t.trackKey);
    if (!had || (!playable(had.folderId) && playable(t.folderId))) best.set(t.trackKey, t);
  }
  return tracks.length === best.size ? [...tracks] : tracks.filter((t) => best.get(t.trackKey) === t);
}

/**
 * Songs a running scan just saved, merged into the shown list (2026-12-18: "songs dont appear as they are scanned, all
 * at the end"). The same rules as reload(): a song replaces its own copy (same folder and file), a folder no longer in
 * the library never shows, and one copy of each song (uniqueTracks). New songs go at the end (screens sort anyway).
 * Pure, unit-tested; returns `tracks` itself when nothing changes.
 */
export function mergeScanned(tracks: readonly Track[], incoming: readonly Track[], known: ReadonlySet<string>, playable: (folderId: string) => boolean = () => true): Track[] {
  const add = new Map<string, Track>();
  for (const t of incoming) if (known.has(t.folderId)) add.set(trackId(t), t);
  if (!add.size) return tracks as Track[];
  const out = tracks.map((t) => {
    const id = trackId(t);
    const n = add.get(id);
    if (!n) return t;
    add.delete(id);
    return n;
  });
  for (const t of add.values()) out.push(t);
  return uniqueTracks(out, playable);
}

/**
 * How often songs found by a running scan join the list and the search index: the first batch at once (the first songs
 * show as soon as they are saved), then at most once per `flushMs`. Each join re-sorts and regroups the whole library,
 * so a big library's joins are spaced further apart: never more than `maxShare` of the time goes to joins (a join that
 * took 150 ms waits 1.5 s). Mutable for tests and measuring (M14 item 7).
 */
export const scanTuning = { flushMs: 1000, maxShare: 0.1 };
/** How long the last join held the main thread: the merge, the index patch and the render that runs at once (measured
 * to the next task; while scanning, the screens render the songs themselves in background slices, useData in kit.tsx). */
let joinCost = 0;

/**
 * Collects the scan's batches between joins (a song saved twice keeps its newest copy) and hands them to `flush`, at
 * once when the last join is `ms` old, else when it will be. `stop()` drops what is waiting: the reload at the
 * end of the scan reads everything from the database, which stays the source of truth.
 */
export function scanBatcher(flush: (tracks: Track[]) => void, ms: number | (() => number) = scanTuning.flushMs, now: () => number = () => Date.now()) {
  let pending = new Map<string, Track>();
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const run = () => {
    timer = null;
    if (stopped || !pending.size) return;
    last = now();
    const out = [...pending.values()];
    pending = new Map();
    flush(out);
  };
  return {
    add(tracks: readonly Track[]) {
      if (stopped) return;
      for (const t of tracks) pending.set(trackId(t), t);
      if (timer) return;
      const wait = last + (typeof ms === 'number' ? ms : ms()) - now();
      if (wait <= 0) run();
      else timer = setTimeout(run, wait);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      pending = new Map();
    },
  };
}

/** A scan's batch joins the shown list; the search index is patched (not rebuilt) so a join costs about its own size. */
function applyScanned(incoming: Track[]): void {
  const known = new Set(state.folders.map((f) => f.id));
  const canPlay = new Set(state.folders.filter((f) => f.access === 'granted' || f.access === 'session').map((f) => f.id));
  const tracks = mergeScanned(state.tracks, incoming, known, (id) => canPlay.has(id));
  if (tracks === state.tracks) return;
  for (const t of incoming) if (known.has(t.folderId)) allRows.set(trackId(t), t);
  const copies = buildCopies([...allRows.values()]);
  const t0 = performance.now();
  const index = state.index ? patchIndex(state.index, state.tracks, tracks) : buildIndex(tracks);
  set({ tracks, copies, index });
  // React renders the change in a microtask; the next task sees the join's whole cost.
  setTimeout(() => (joinCost = performance.now() - t0), 0);
}

/** Folders linked twice, or one linked folder inside another: keep one (the older, or the outer), drop the rest. */
async function mergeOverlappingFolders(): Promise<void> {
  const d = await db();
  const linked = (await d.getAll('folders')).filter((f) => f.handle).sort((x, y) => x.linkedAt - y.linkedAt);
  const drop = new Set<string>();
  for (let i = 0; i < linked.length; i++)
    for (let j = i + 1; j < linked.length; j++) {
      const a = linked[i];
      const b = linked[j];
      if (drop.has(a.id) || drop.has(b.id)) continue;
      const rel = await folderRelation(a.handle!, b.handle!);
      if (rel === 'same' || rel === 'inside') drop.add(b.id);
      else if (rel === 'contains') drop.add(a.id);
    }
  for (const id of drop) await deleteFolder(id);
}

/** The song behind a file id, also when another copy of the song is the one shown. */
export const keyOfCopy = (id: string): string | null => allRows.get(id)?.trackKey ?? null;

/** Delete a folder, its songs and any cover no other song uses. Likes, playlists, stats and analyses are kept
 * (they hang off trackKey), so linking the folder again brings everything back. */
async function deleteFolder(folderId: string): Promise<void> {
  const d = await db();
  const tx = d.transaction(['folders', 'tracks', 'covers', 'meta'], 'readwrite');
  const tracks = tx.objectStore('tracks');
  // A song whose tags were corrected keeps its first key (its likes hang on it). Read fresh, it would get another one:
  // remember which key it had, for when the folder comes back.
  const meta = tx.objectStore('meta');
  const kept = { ...((await meta.get('keptKeys')) as Record<string, string> | undefined) };
  for (const t of await tracks.index('byFolder').getAll(folderId)) {
    const fresh = trackKeyOf(t.artist, t.title, t.durationMs);
    if (fresh !== t.trackKey) kept[fresh] = t.trackKey;
  }
  if (Object.keys(kept).length) await meta.put(kept, 'keptKeys');
  for (const k of await tracks.index('byFolder').getAllKeys(folderId)) await tracks.delete(k);
  await tx.objectStore('folders').delete(folderId);
  const used = new Set((await tracks.getAll()).map((t) => t.coverId).filter((c): c is string => !!c));
  const covers = tx.objectStore('covers');
  for (const k of await covers.getAllKeys()) if (!used.has(k)) await covers.delete(k);
  await tx.objectStore('meta').delete('searchIndex'); // rebuilt from the remaining songs
  await tx.done;
  sessionFiles.delete(folderId);
}

/** Stop a running scan of this folder and wait for it, so it cannot write songs after the folder is gone. */
async function stopScanOf(folderId: string): Promise<void> {
  const h = current;
  if (!h || state.scan?.folderId !== folderId) return;
  h.cancel();
  await h.done.catch(() => {});
}

/** Read the library from IndexedDB. `extra` lands in the same update (the end of a scan clears `scan` with the final
 * list, so listeners see the new songs and the finished scan together). */
async function reload(extra: Partial<LibraryState> = {}): Promise<void> {
  const d = await db();
  const [stored, all, json] = await Promise.all([d.getAll('folders'), d.getAll('tracks'), d.get('meta', 'searchIndex')]);
  const folders = await Promise.all(stored.map(async (f) => ({ ...f, access: await accessOf(f) })));
  const canPlay = new Set(folders.filter((f) => f.access === 'granted' || f.access === 'session').map((f) => f.id));
  const known = new Set(folders.map((f) => f.id));
  // Songs of a folder that no longer exists (a scan that was still writing when it was removed) never show.
  const linked = all.filter((t) => known.has(t.folderId));
  const tracks = uniqueTracks(linked, (id) => canPlay.has(id));
  allRows = new Map(linked.map((t) => [trackId(t), t]));
  const copies = buildCopies(linked);
  let index: MiniSearch | null = null;
  try {
    // The saved index lists every copy; when copies were folded together, build one over what is shown.
    index = typeof json === 'string' && tracks.length === all.length ? loadIndex(json) : tracks.length ? buildIndex(tracks) : null;
  } catch {
    index = tracks.length ? buildIndex(tracks) : null;
  }
  set({ ready: true, folders, tracks, copies, index, ...extra });
}

/** A first scan that the page did not live to finish goes on at the next visit (never one the user stopped). */
async function finishScans(): Promise<void> {
  for (const f of state.folders) if (f.handle && f.access === 'granted' && f.lastScanAt === null && !f.stopped) await library.rescan(f.id).catch(() => {});
  await rereadOld().catch(() => {});
}

/** The player reads names better since these songs were scanned: each folder is read again once, by itself. */
async function rereadOld(): Promise<void> {
  const d = await db();
  const old = new Set([...allRows.values()].filter((t) => t.metadataVersion < METADATA_VERSION).map((t) => t.folderId));
  for (const f of state.folders) {
    if (!old.has(f.id) || !f.handle || f.access !== 'granted' || f.stopped) continue;
    const tried = ((await d.get('meta', 'reread')) ?? {}) as Record<string, number>;
    if (tried[f.id] === METADATA_VERSION) continue; // (songs that cannot be reached stay as they were)
    await library.rescan(f.id);
    if (state.folders.some((x) => x.id === f.id && !x.stopped && (x.lastScanAt ?? 0) > (f.lastScanAt ?? 0))) await d.put('meta', { ...tried, [f.id]: METADATA_VERSION }, 'reread');
  }
}

export { KEPT_ID };
export const KEPT_NAME = 'From sessions';
const KEPT_DIR = 'jb-kept-songs';
const privateRoot = async () => (typeof navigator === 'undefined' ? null : ((await navigator.storage?.getDirectory?.().catch(() => null)) ?? null));

export type LinkResult = { kind: 'added' } | { kind: 'same'; name: string } | { kind: 'inside'; name: string } | { kind: 'replaced'; names: string[] };

export const library = {
  load: () =>
    mergeOverlappingFolders()
      .catch(() => {})
      .then(() => reload())
      .then(() => void finishScans())
      .catch((e: unknown) => set({ ready: true, error: `The library could not be opened: ${e instanceof Error ? e.message : String(e)}` })),

  /**
   * Link a folder picked with Chrome's folder picker (handle kept, survives reloads). The same folder again just
   * rescans it; a folder inside a linked one is already covered; a folder that holds linked ones replaces them.
   */
  async linkFolder(handle: FileSystemDirectoryHandle): Promise<LinkResult> {
    const d = await db();
    const replaced: { id: string; name: string }[] = [];
    for (const f of await d.getAll('folders')) {
      if (!f.handle) continue;
      const rel = await folderRelation(f.handle, handle);
      if (rel === 'same') {
        await d.put('folders', { ...f, handle }); // the fresh handle carries the permission just granted
        await reload();
        await library.rescan(f.id);
        return { kind: 'same', name: f.name };
      }
      if (rel === 'inside') return { kind: 'inside', name: f.name };
      if (rel === 'contains') replaced.push({ id: f.id, name: f.name });
    }
    for (const r of replaced) {
      await stopScanOf(r.id);
      await deleteFolder(r.id);
    }
    const id = crypto.randomUUID();
    keepStorage();
    await d.put('folders', { id, name: handle.name, linkedAt: Date.now(), lastScanAt: null, trackCount: 0, handle });
    await reload();
    await library.rescan(id);
    return replaced.length ? { kind: 'replaced', names: replaced.map((r) => r.name) } : { kind: 'added' };
  },

  /** Where songs are kept inside the app. Null: this browser cannot write there. */
  canKeep: () => typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype && !!navigator.storage?.getDirectory,
  async keptDir(): Promise<FileSystemDirectoryHandle | null> {
    if (!library.canKeep()) return null;
    return (await privateRoot())?.getDirectoryHandle(KEPT_DIR, { create: true }).catch(() => null) ?? null;
  },
  /** The kept songs as a linked folder. Only the files just written are read, here and now: a scan of a large folder that
   *  runs meanwhile goes on, and the music does not wait for it. */
  async linkKept(handle: FileSystemDirectoryHandle, named: ReadonlyMap<string, { key: string; title?: string; artist?: string }>): Promise<void> {
    const d = await db();
    if (!(await d.get('folders', KEPT_ID))) await d.put('folders', { id: KEPT_ID, name: KEPT_NAME, linkedAt: Date.now(), lastScanAt: null, trackCount: 0, handle });
    const [{ scanFolder }, { putBatch }, { dirFromHandle }] = await Promise.all([import('./scan'), import('./db'), import('./dirSources')]);
    const root = dirFromHandle(handle);
    await scanFolder({ ...root, async *entries() { for await (const e of root.entries()) if (named.has(e[0])) yield e; } }, KEPT_ID, {
      existing: new Map(),
      named,
      saveBatch: (tracks, covers) => putBatch(d, tracks, covers),
      removeMissing: async () => 0,
      progress: () => {},
    });
    const all = await d.getAll('tracks');
    await d.put('meta', serialiseIndex(buildIndex(all)), 'searchIndex');
    const f = await d.get('folders', KEPT_ID);
    if (f) await d.put('folders', { ...f, lastScanAt: Date.now(), trackCount: all.filter((t) => t.folderId === KEPT_ID).length });
    await reload();
  },

  /** Take a folder out of the library (its songs leave; likes, playlists and stats stay for when it comes back). The
   *  songs kept inside the app have no other place: they are deleted. */
  async removeFolder(folderId: string): Promise<void> {
    await stopScanOf(folderId);
    await deleteFolder(folderId);
    if (folderId === KEPT_ID) await (await privateRoot())?.removeEntry(KEPT_DIR, { recursive: true }).catch(() => {});
    await reload();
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
    if (granted) void rereadOld().catch(() => {});
    return granted;
  },

  /** Scans take turns: another folder's scan is waited for (it used to be cut off, and its songs stayed away). The same
   * folder again starts over. */
  async rescan(folderId: string, files?: File[]): Promise<void> {
    while (current && state.scan && state.scan.folderId !== folderId) await current.done.then(() => new Promise((r) => setTimeout(r, 0)), () => {});
    return scanNow(folderId, files);
  },

  cancelScan() {
    const id = state.scan?.folderId;
    current?.cancel();
    // Stopped by hand: not taken up again at the next visit.
    if (id) void db().then(async (d) => { const f = await d.get('folders', id); if (f) await d.put('folders', { ...f, stopped: true }); }).catch(() => {});
  },
};

async function scanNow(folderId: string, files?: File[]): Promise<void> {
  const f = (await (await db()).get('folders', folderId)) ?? null;
  if (!f) return;
  current?.cancel();
  const source = f.handle ? { folderId, handle: f.handle } : { folderId, files: files ?? [...(sessionFiles.get(folderId)?.values() ?? [])] };
  setProgress({ folderId, progress: { phase: 'listing', found: 0, done: 0, added: 0, updated: 0, unchanged: 0, failed: 0, removed: 0 } });
  set({ scan: { folderId }, error: null });
  // Songs show while the scan runs (batches join the list about once a second); a scan that another one replaced
  // stops updating the screen at once.
  joinCost = 0;
  const batcher = scanBatcher(
    (tracks) => current === handle && applyScanned(tracks),
    () => Math.max(scanTuning.flushMs, joinCost / scanTuning.maxShare),
  );
  const handle: ScanHandle = startScan(
    source,
    (progress) => current === handle && setProgress({ folderId, progress }),
    (tracks) => current === handle && batcher.add(tracks),
  );
  current = handle;
  try {
    const r = await handle.done;
    if (r?.progress?.unreadable) set({ error: `${r.progress.unreadable === 1 ? 'One folder' : `${r.progress.unreadable} folders`} inside “${f.name}” could not be read. Songs from there are kept as they were.` });
  } catch (e) {
    set({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    batcher.stop();
    if (current === handle) current = null;
    // The final list comes from the database (the source of truth), in the same update that ends the scan. A newer
    // scan already running keeps its own progress.
    try {
      await reload(current ? {} : { scan: null });
    } finally {
      if (!current) {
        if (state.scan) set({ scan: null });
        setProgress(null);
      }
    }
  }
}

/** Object URLs for covers, cached for the page's lifetime (a cover is shared by many tracks). */
const coverUrls = new Map<string, Promise<string | null>>();
export function coverUrl(coverId: string): Promise<string | null> {
  if (isSessionCover(coverId)) return sessionCoverUrl(coverId); // (a song on somebody else's device)
  let p = coverUrls.get(coverId);
  if (!p) {
    p = db()
      .then((d) => d.get('covers', coverId))
      .then((c) => (c ? URL.createObjectURL(c.bytes) : null));
    coverUrls.set(coverId, p);
  }
  return p;
}
