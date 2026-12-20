import type { Track } from './model';

/**
 * M11 WP5: one song, many files (2026-12-13: "a song can be in multiple folders that were imported aswell ... a song
 * should appear at max once in a playlist or list").
 *
 * Identity rule: a SONG is its `trackKey` (identity.ts: primary artist | title | 4 s duration bucket, from the tags).
 * Every file with the same trackKey is a COPY of that song, in whatever linked folder or sub-folder it sits. The library
 * shows one copy (store.ts `uniqueTracks`); likes, playlists, play logs, stats, analyses and lyrics all hang off the
 * trackKey, so copies never count twice. This module keeps what the shown list drops: every copy's place, so a song can
 * be found by ANY folder it is in, and each linked folder can list its own songs in path order.
 *
 * Pure (no IndexedDB, no React); unit-tested in src/__tests__/wp5-identity.test.ts.
 */
export type Copy = { folderId: string; fileKey: string; trackKey: string };
export type CopyIndex = {
  /** trackKey -> every copy of that song (linked-folder order, then path order). */
  byKey: ReadonlyMap<string, readonly Copy[]>;
  /** folderId -> every file in that linked folder, in path order (sub-folders included). */
  byFolder: ReadonlyMap<string, readonly Copy[]>;
};
export const EMPTY_COPIES: CopyIndex = { byKey: new Map(), byFolder: new Map() };

/** Path order: the order a file browser shows ("2 x" before "10 x"; case and accents ignored). */
export const comparePath = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

export function buildCopies(rows: readonly Pick<Track, 'folderId' | 'fileKey' | 'trackKey'>[]): CopyIndex {
  const byFolder = new Map<string, Copy[]>();
  for (const r of rows) {
    const c: Copy = { folderId: r.folderId, fileKey: r.fileKey, trackKey: r.trackKey };
    const list = byFolder.get(r.folderId);
    if (list) list.push(c);
    else byFolder.set(r.folderId, [c]);
  }
  const byKey = new Map<string, Copy[]>();
  for (const list of byFolder.values()) {
    list.sort((a, b) => comparePath(a.fileKey, b.fileKey));
    for (const c of list) {
      const k = byKey.get(c.trackKey);
      if (k) k.push(c);
      else byKey.set(c.trackKey, [c]);
    }
  }
  return { byKey, byFolder };
}

/* ---------------- folder values (the "Folder" filter) ---------------- */

/**
 * A folder filter value: the linked folder's id alone ("f1") for the whole folder, or "f1/Sub/Deeper" for a sub-folder.
 * Folder ids are UUIDs (no "/"), so the first "/" splits them.
 */
export const folderValue = (folderId: string, dir = '') => (dir ? `${folderId}/${dir}` : folderId);
export function parseFolderValue(v: string): { folderId: string; dir: string } {
  const i = v.indexOf('/');
  return i < 0 ? { folderId: v, dir: '' } : { folderId: v.slice(0, i), dir: v.slice(i + 1) };
}
/** The folder values one file is in: its linked folder, then every sub-folder on its path ("f1", "f1/A", "f1/A/B"). */
export function folderValuesOfFile(folderId: string, fileKey: string): string[] {
  const parts = fileKey.split('/').slice(0, -1);
  const out = [folderId];
  for (let i = 1; i <= parts.length; i++) out.push(folderValue(folderId, parts.slice(0, i).join('/')));
  return out;
}
/** Every folder value a SONG is in: the union over all its copies (a song matches if ANY copy is in the folder). */
export function folderValuesOfSong(copies: readonly Pick<Copy, 'folderId' | 'fileKey'>[]): string[] {
  const out = new Set<string>();
  for (const c of copies) for (const v of folderValuesOfFile(c.folderId, c.fileKey)) out.add(v);
  return [...out];
}

export type FolderOption = { value: string; label: string; depth: number };
/**
 * The folder filter's options, as a tree in path order: each linked folder, then its sub-folders under it. A sub-folder's
 * label is its path under the linked folder ("Road trips › Slow"). `names`: folderId -> the linked folder's name.
 */
export function folderOptions(index: CopyIndex, names: ReadonlyMap<string, string>): FolderOption[] {
  const out: FolderOption[] = [];
  // Linked folders A to Z (the stored order is by random id).
  const ids = [...names.keys()].filter((id) => index.byFolder.has(id)).sort((a, b) => comparePath(names.get(a) ?? '', names.get(b) ?? ''));
  for (const id of ids) {
    const name = names.get(id) ?? 'Folder';
    out.push({ value: id, label: name, depth: 0 });
    const dirs = new Set<string>();
    for (const c of index.byFolder.get(id) ?? []) {
      const parts = c.fileKey.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    for (const d of [...dirs].sort(comparePath)) out.push({ value: folderValue(id, d), label: `${name} › ${d.split('/').join(' › ')}`, depth: d.split('/').length });
  }
  return out;
}

/** What the filters need about folders: a song's folder values (by its copies) and the options. */
export type FolderCtx = { of: (t: Pick<Track, 'trackKey' | 'folderId' | 'fileKey'>) => readonly string[]; options: readonly FolderOption[] };
export function folderCtx(index: CopyIndex, names: ReadonlyMap<string, string>): FolderCtx {
  const cache = new Map<string, readonly string[]>();
  return {
    of(t) {
      let v = cache.get(t.trackKey);
      if (!v) {
        const copies = index.byKey.get(t.trackKey);
        // A song the index does not know yet (a scan still running): the shown file's own place.
        v = copies?.length ? folderValuesOfSong(copies) : folderValuesOfFile(t.folderId, t.fileKey);
        cache.set(t.trackKey, v);
      }
      return v;
    },
    options: folderOptions(index, names),
  };
}

/* ---------------- "at most once" ---------------- */

/** Keys kept once, first place wins (2026-12-13: "a song should appear at max once in a playlist or list"). */
export function uniqKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys) {
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out.length === keys.length ? [...keys] : out;
}

/** Songs once each, by trackKey (first place wins). Returns the same array when nothing repeats. */
export function uniqBySong<T extends { trackKey: string }>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  let dup = false;
  for (const t of list) {
    if (seen.has(t.trackKey)) {
      dup = true;
      break;
    }
    seen.add(t.trackKey);
  }
  if (!dup) return list as T[];
  seen.clear();
  return list.filter((t) => (seen.has(t.trackKey) ? false : (seen.add(t.trackKey), true)));
}

/* ---------------- folder playlists ---------------- */

/**
 * One permanent, generated playlist per LINKED folder (2026-12-13: "every folder must display a system generated non
 * temporary playlist on it" + "sub folders dont get their own playlist"). Songs in path order (sub-folders included, as
 * a file browser lists them), each song once (a second copy inside the same folder keeps the first place). Names repeat
 * only if two linked folders share a name: the one linked later gets " (2)". Listed A to Z.
 */
export type FolderPlaylist = { id: string; name: string; items: string[] };
export function folderPlaylists(folders: readonly { id: string; name: string; linkedAt?: number }[], index: CopyIndex): FolderPlaylist[] {
  const used = new Map<string, number>();
  // A to Z by name (the stored order is by random id); the same name: the folder linked first keeps the plain name.
  const sorted = [...folders].sort((a, b) => comparePath(a.name, b.name) || (a.linkedAt ?? 0) - (b.linkedAt ?? 0));
  return sorted.map((f) => {
    const n = (used.get(f.name) ?? 0) + 1;
    used.set(f.name, n);
    const items = uniqKeys((index.byFolder.get(f.id) ?? []).map((c) => c.trackKey));
    return { id: f.id, name: n > 1 ? `${f.name} (${n})` : f.name, items };
  });
}
